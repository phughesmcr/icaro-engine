// The client Worker's build (cloudflare/client/build.js): what the allowlist
// takes, what the deny check refuses, and that everything the page loads by
// name is on the allowlist, and that no pak is deployed but Icaro's own base
// pak, built from base/. Vite itself isn't run here (that needs --allow-run=node); what the build does around it is.

import { assert, assertThrows } from "./support/assert.js";
import {
  Client_Allowed,
  Client_Art,
  CLIENT_BASE_PAK,
  Client_BasePak,
  CLIENT_BUNDLE,
  Client_CheckDist,
  Client_DenyReason,
  Client_DistPath,
  CLIENT_ENGINE_PAK,
  Client_EnginePak,
  CLIENT_FILES,
  Client_Headers,
  Client_IndexAssets,
  Client_InlineScripts,
  Client_IsBundleInput,
  Client_IsViteAsset,
  Client_ScriptHash,
  Client_SelectFiles,
  Client_ServiceWorker,
  Client_SourceMap,
  Client_ViteArgs,
} from "../cloudflare/client/build.js";
import { Base_Build, Base_Progs } from "../tools/base/build.js";
import { EnginePak_Build } from "../tools/base/engine_pak.js";
import {
  LauncherArt_Build,
  LauncherArt_Paths,
} from "../tools/base/launcher_art.js";
import { Base_ReadSources } from "../tools/base/sources.js";

const root = new URL("../", import.meta.url);

Deno.test("client build: allowlist takes the client and nothing else", () => {
  for (
    const path of [
      "web/index.html",
      "src/app/main.ts",
      "web/sw.js",
      "web/manifest.webmanifest",
      "LICENSE",
      "src/host.js",
      "web/static/maps/mymap.bsp",
      "web/static/splash/a.png",
    ]
  ) {
    assert(Client_Allowed(path), `${path} should be allowed`);
  }
  for (
    const path of [
      "server/lobby_server.ts",
      "server/cert.pem",
      "tests/client_build_test.js",
      "docs/README.md",
      "tools/base/launcher_art.js",
      "cloudflare/lobby/wrangler.jsonc",
      "deno.json",
      "package.json",
      "vite.config.ts",
      ".gitignore",
      "AGENTS.md",
      "index.html",
      "static/icon.svg",
      "web/README.md",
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
      "src/net_rtclobby.ts",
      "src/librequake.ts",
      "static/maps/mymap.txt",
      "static/screenshots/e1m1.jpg",
      "assets/index-D-h1HY7r.js",
      "assets/zip-module-CIooyN6H.wasm",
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
    "web/static/pak0.pak",
    "server/key.pem",
  ]);
  assert(missing.length === 0, `missing: ${missing}`);
  assert(
    denied.length === 1 && denied[0].path === "web/static/pak0.pak",
    `denied: ${JSON.stringify(denied)}`,
  );
  assert(files.includes("web/static/pak0.pak") === false, "pak0 selected");
  assert(files.includes("server/key.pem") === false, "server file selected");
});

Deno.test("client build: missing root files are reported", () => {
  const { missing } = Client_SelectFiles(["src/host.js"]);
  assert(missing.length === CLIENT_FILES.length, `missing: ${missing}`);
});

Deno.test("client build: sw.js precache list and index.html links are deployable", async () => {
  const sw = await Deno.readTextFile(new URL("web/sw.js", root));
  const shell = sw.match(/const SHELL = \[([\s\S]*?)\];/);
  assert(shell !== null, "no SHELL list in sw.js");
  const precached = [...shell[1].matchAll(/"([^"]+)"/g)].map((m) => m[1])
    .filter((path) => path !== "./");
  assert(precached.length > 0, "empty SHELL list");

  const html = await Deno.readTextFile(new URL("web/index.html", root));
  const linked = [...html.matchAll(/(?:href|src)="([^"]+)"/g)]
    .map((m) => m[1])
    .filter((ref) => /^[a-z]+:|^\/\/|^#/i.test(ref) === false);
  assert(linked.length > 0, "no local links in index.html");

  // tracked files, or the art that client-build draws. A site path is
  // web/<path> in the repository, except the entry, which is in src/ (the
  // page loads it as ../src/app/main.ts)
  const art = new Set(LauncherArt_Paths());
  for (const path of [...precached, ...linked]) {
    const repo = path.startsWith("../src/") ?
      path.slice("../".length) :
      path === CLIENT_BUNDLE ?
      path :
      "web/" + path;
    assert(Client_Allowed(repo), `${repo} is not on the allowlist`);
    const reason = Client_DenyReason(repo);
    assert(reason === null, `${repo} denied: ${reason}`);
    if (art.has(path) === false) await Deno.stat(new URL(repo, root));
  }
});

Deno.test("client build: the dist/ check catches strays and denied files", () => {
  const files = ["index.html", "assets/index-AbCd1234.js"];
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

Deno.test("client build: dist/ may hold the base pak, by its exact path only", () => {
  assert(CLIENT_BASE_PAK === "static/icaro/id1/pak0.pak", CLIENT_BASE_PAK);
  const files = ["index.html", CLIENT_BASE_PAK];
  const strays = Client_CheckDist(files, files);
  assert(strays.length === 0, `base pak refused: ${strays}`);
  // not built, so not expected: a stray
  assert(
    Client_CheckDist([CLIENT_BASE_PAK], ["index.html"]).length === 1,
    "an unexpected base pak passed",
  );
  for (
    const path of [
      "static/icaro/id1/pak1.pak",
      "static/icaro/id1/PAK0.PAK",
      "static/icaro/pak0.pak",
      "static/Icaro/id1/pak0.pak",
      "assets/static/icaro/id1/pak0.pak",
      "static/icaro/id1/progs.dat",
      "static/id1/pak0.pak",
    ]
  ) {
    // even when the build lists it as expected
    assert(
      Client_CheckDist([path], [path]).length === 1,
      `${path} passed the dist/ check`,
    );
  }
  assert(CLIENT_ENGINE_PAK === "static/icaro/engine.pak", CLIENT_ENGINE_PAK);
  assert(
    Client_CheckDist([CLIENT_ENGINE_PAK], [CLIENT_ENGINE_PAK]).length === 0,
    "the engine pak refused",
  );
  assert(
    Client_CheckDist(["static/engine.pak"], ["static/engine.pak"]).length === 1,
    "an engine.pak elsewhere passed the dist/ check",
  );
  // a tracked copy (under web/, where it would be served from) is still
  // refused: committing a pak stays banned
  const { denied } = Client_SelectFiles([
    ...CLIENT_FILES,
    "web/" + CLIENT_BASE_PAK,
  ]);
  assert(denied.length === 1, "a tracked base pak was selected");
});

Deno.test("client build: the base pak is base-build's, from tracked sources only", async () => {
  const sources = Base_ReadSources(new URL("base", root).pathname);
  const tracked = [...sources.keys()].map((name) => "base/" + name);
  const read = (path) => Deno.readFile(new URL(path, root));
  const built = await Client_BasePak(
    // dot files and files outside base/ are left out
    [...tracked, "base/.DS_Store", "src/core/pak.ts"],
    read,
  );
  const expected = Base_Build(sources, Base_Progs(sources));
  assert(built.byteLength === expected.byteLength, "size differs");
  assert(built.every((b, i) => b === expected[i]), "bytes differ");
});

Deno.test("client build: the engine pak is built from tracked sources", async () => {
  const sources = Base_ReadSources(new URL("base", root).pathname);
  const built = await Client_EnginePak(
    [...sources.keys()].map((name) => "base/" + name),
    (path) => Deno.readFile(new URL(path, root)),
  );
  assert(built.join() === EnginePak_Build(sources).join(), "not the same pak");
});

Deno.test("client build: the launcher's art is built from tracked sources", async () => {
  const sources = Base_ReadSources(new URL("base", root).pathname);
  const built = await Client_Art(
    [...sources.keys()].map((name) => "base/" + name),
    (path) => Deno.readFile(new URL(path, root)),
  );
  assert(
    built.map(([path]) => path).join() === LauncherArt_Paths().join(),
    "not every file",
  );
  for (const [path, bytes] of built.slice(0, 2)) {
    assert(bytes.join() === LauncherArt_Build(path, sources).join(), path);
  }
  // and the deny check lets each into dist/
  for (const [path] of built) assert(Client_DenyReason(path) === null, path);
});

Deno.test("client build: _headers hashes inline scripts and sets immutable caching for /assets/*", async () => {
  // Source index.html keeps the dev-only import map (one inline script; SW
  // registration lives in src/app/main.ts)
  const html = await Deno.readTextFile(new URL("web/index.html", root));
  const scripts = Client_InlineScripts(html);
  assert(scripts.length === 1, `inline scripts: ${scripts.length}`);
  assert(
    scripts[0].includes('"imports"'),
    "the import map is the only inline script in source index.html",
  );
  const headers = await Client_Headers(html);
  const lines = headers.split("\n");
  assert(lines[1] === "/*", "global rule first");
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
  // WebAssembly compiles (libopenmpt & zip.js); JavaScript eval and inline
  // scripts stay blocked
  const scriptSrc = csp.split("; ").find((d) => d.startsWith("script-src "));
  assert(scriptSrc !== undefined, "no script-src");
  assert(scriptSrc.includes(" 'wasm-unsafe-eval'"), "WebAssembly blocked");
  assert(
    /'unsafe-(eval|inline|hashes)'/.test(scriptSrc) === false,
    "no unsafe scripts",
  );

  // Vite production index.html has zero inline scripts, so script-src needs no
  // script hashes
  const builtHeaders = await Client_Headers(
    '<!DOCTYPE html><html><head><script type="module" src="./assets/index-AbCd1234.js"></script></head></html>',
  );
  assert(
    builtHeaders.includes(
      "script-src 'self' 'wasm-unsafe-eval' https://challenges.cloudflare.com;",
    ),
    "built CSP should have no script hashes",
  );
  assert(
    builtHeaders.includes(
      "/assets/*\n  Cache-Control: public, max-age=31536000, immutable",
    ),
    "immutable Cache-Control for /assets/*",
  );
  // application/octet-stream is not compressed by Cloudflare
  assert(
    builtHeaders.includes(
      "/static/icaro/id1/pak0.pak\n  Content-Type: application/x-protobuf",
    ),
    "compressible Content-Type for the base pak",
  );
  assert(
    builtHeaders.includes(
      "/static/icaro/engine.pak\n  Content-Type: application/x-protobuf",
    ),
    "compressible Content-Type for the engine pak",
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

Deno.test("client build: Vite consumes the entry, index.html, src/ and static/vendor/", () => {
  for (
    const path of [
      "src/app/main.ts",
      "web/index.html",
      "src/games/quake/host.js",
      "src/platform/sys.ts",
      "src/core/mathlib.ts",
      "src/platform/browser/host_tick_worker.js",
      "web/static/vendor/nipplejs-1.0.4/index.mjs",
    ]
  ) {
    assert(Client_IsBundleInput(path), path + " should be a Vite input");
  }
  for (
    const path of [
      "web/sw.js",
      "web/manifest.webmanifest",
      "LICENSE",
      "web/static/icon.svg",
      "web/static/screenshots/e1m1.jpg",
    ]
  ) {
    assert(
      Client_IsBundleInput(path) === false,
      path + " should be copied as-is",
    );
  }
});

Deno.test("client build: Vite output allowlist accepts index.html and hashed assets only", () => {
  const args = Client_ViteArgs();
  assert(args[0].endsWith("vite/bin/vite.js"), "vite bin: " + args[0]);
  assert(args.includes("build"), "missing build subcommand");
  assert(args.includes("vite.config.ts"), "missing vite.config.ts");

  for (
    const path of [
      "index.html",
      "assets/index-D-h1HY7r.js",
      "assets/index-D-h1HY7r.js.map",
      "assets/three-PpZa2nll.js",
      "assets/host_tick_worker-B4ZfpLN3.js",
      "assets/zip-module-CIooyN6H.wasm",
      "assets/style-AbCd1234.css",
      "assets/style-AbCd1234.css.map",
    ]
  ) {
    assert(Client_IsViteAsset(path), path + " should be allowed Vite output");
  }
  for (
    const path of [
      "assets/static/pak0.pak",
      "assets/nested/file.js",
      "assets/.hidden.js",
      "src/host.js",
      "main.js",
      "static/pak0.pak",
    ]
  ) {
    assert(
      Client_IsViteAsset(path) === false,
      path + " should be rejected as Vite output",
    );
  }
});

Deno.test("client build: source map names repository paths, selected ones only", () => {
  const repo = new URL("file:///home/someone/engine/");
  const mapURL = new URL(
    "file:///home/someone/engine/cloudflare/client/dist/assets/index-abc.js.map",
  );
  const inputs = [
    "src/app/main.ts",
    "src/games/quake/host.js",
    "src/platform/sys.ts",
    "web/static/vendor/nipplejs-1.0.4/index.mjs",
  ];
  const map = {
    version: 3,
    sources: [
      "../../../../src/games/quake/host.js",
      "../../../../src/platform/sys.ts",
      "../../../../src/app/main.ts",
      "../../../../web/static/vendor/nipplejs-1.0.4/index.mjs",
      "../../../../node_modules/three/build/three.module.js",
      "../../../../__vite-browser-external",
    ],
  };
  const out = Client_SourceMap(map, mapURL, repo, inputs);
  assert(
    out.sources.join() ===
      "src/games/quake/host.js,src/platform/sys.ts,src/app/main.ts,web/static/vendor/nipplejs-1.0.4/index.mjs,node_modules/three/build/three.module.js,__vite-browser-external",
    out.sources.join(),
  );
  assert(out.version === 3, "fields lost");
  for (
    const source of ["../../../../server/x.js", "../../../../../other/y.js"]
  ) {
    assertThrows(
      () => Client_SourceMap({ sources: [source] }, mapURL, repo, inputs),
      /the bundle holds a file the build didn't select/,
      source + " passed",
    );
  }
});

Deno.test("client build: Client_IndexAssets and Client_ServiceWorker wire hashed bundles and build id", async () => {
  const builtHtml = [
    "<!DOCTYPE html><html><head>",
    '<script type="module" crossorigin src="./assets/index-D-h1HY7r.js"></script>',
    '<link rel="modulepreload" crossorigin href="./assets/rolldown-runtime-BLXQ4ufn.js">',
    '<link rel="modulepreload" crossorigin href="./assets/three-PpZa2nll.js">',
    "</head><body></body></html>",
  ].join("\n");
  const assets = Client_IndexAssets(builtHtml);
  assert(
    assets.join() ===
      "assets/index-D-h1HY7r.js,assets/rolldown-runtime-BLXQ4ufn.js,assets/three-PpZa2nll.js",
    "assets: " + assets.join(),
  );
  assertThrows(
    () => Client_IndexAssets("<html></html>"),
    /loads no assets\/ scripts/,
    "no assets passed",
  );

  const sw = await Deno.readTextFile(new URL("web/sw.js", root));
  const rewritten = Client_ServiceWorker(
    sw,
    [...assets, "assets/host_tick_worker-B4ZfpLN3.js"],
    "deadbeef1234",
  );
  const shell = /const SHELL = \[([\s\S]*?)\];/.exec(rewritten)[1];
  for (const asset of [...assets, "assets/host_tick_worker-B4ZfpLN3.js"]) {
    assert(shell.includes('"' + asset + '"'), asset + " isn't precached");
  }
  assert(
    shell.includes('"' + CLIENT_BUNDLE + '"') === false,
    "the unbuilt entry is still precached",
  );
  assert(
    rewritten.includes('const CACHE_NAME = "icaro-v2-deadbeef1234";'),
    "CACHE_NAME missing buildId",
  );
  assertThrows(
    () => Client_ServiceWorker(sw, [], "deadbeef1234"),
    /at least one built asset/,
    "empty assets passed",
  );
  assertThrows(
    () => Client_ServiceWorker(sw, assets, "bad id!"),
    /invalid buildId: bad id!/,
    "invalid buildId passed",
  );
  assertThrows(
    () => Client_ServiceWorker("", assets, "deadbeef1234"),
    /doesn't precache .* once/,
    "missing SHELL passed",
  );
});

Deno.test("client build: static/llms.txt ships as it is, and index.html links it", async () => {
  const path = "web/static/llms.txt";
  const html = await Deno.readTextFile(new URL("web/index.html", root));
  assert(
    /<link\b[^>]*rel="alternate"[^>]*href="static\/llms\.txt">/.test(html),
    "index.html has no link to llms.txt",
  );
  // copied byte for byte into dist/, not handed to Vite
  assert(Client_Allowed(path), "not on the allowlist");
  assert(Client_DenyReason(path) === null, "denied");
  assert(Client_IsBundleInput(path) === false, "Vite would consume it");
  assert(CLIENT_FILES.includes(path), "a build without it must fail");
  assert(Client_DistPath(path) === "static/llms.txt", Client_DistPath(path));
  assert(Client_CheckDist([path], [path]).length === 0, "a stray in dist/");

  const text = await Deno.readTextFile(new URL(path, root));
  for (const call of ["window.icaro", "icaro.help()", "icaro.use("]) {
    assert(text.includes(call), "llms.txt doesn't mention " + call);
  }
});
