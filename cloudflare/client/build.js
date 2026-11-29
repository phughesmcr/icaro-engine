// Builds dist/ for the icaro-client Worker (README.md): the browser client's
// files from an allowlist, never the working tree as a whole. main.js and
// src/ are not copied: `deno bundle` turns them into one minified main.js,
// which index.html and sw.js are rewritten to load by a versioned URL.
//
//   deno task client-build [--allow-dirty]
//
// Only files git tracks are copied, so gitignored data (paks, CD
// rips, certs) can't get in, and every copied path then goes through a deny
// check as a second guard, as tools/check_container_image.sh does for the
// room image. The build refuses to run while a client file has uncommitted
// changes, so dist/ is what HEAD holds; --allow-dirty overrides that.

/** Files at the repository root that the page loads. */
export const CLIENT_FILES = [
  "index.html",
  "main.js",
  "sw.js",
  "manifest.webmanifest",
  "LICENSE",
];

/** Folders whose tracked files are copied whole. */
export const CLIENT_DIRS = ["src/", "static/"];

/** The engine's entry point, and the bundle's name in dist/. */
export const CLIENT_BUNDLE = "main.js";
export const CLIENT_BUNDLE_MAP = CLIENT_BUNDLE + ".map";

/**
 * Classic Workers the bundle loads from beside itself, by their path in the
 * repository. The bundler doesn't emit them, so each is copied to the root of
 * dist/, where the bundle's `new URL("./x.js", import.meta.url)` looks.
 */
export const CLIENT_WORKERS = ["src/host_tick_worker.js"];

/** Workers static assets refuse a file over 25 MiB. */
export const CLIENT_MAX_FILE_BYTES = 25 * 1024 * 1024;

// Folders that hold registered or commercial data, a player's CD rips, or
// LibreQuake, whose paks are over the asset size limit and are served from
// elsewhere (src/librequake.js LQ_DOWNLOAD_BASE) (.gitignore, AGENTS.md "Game
// data"). Matched on any folder name in a path, in any case.
const DENIED_DIRS = new Set([
  "librequake",
  "hipnotic",
  "rogue",
  "rerelease",
  "id1",
  "mg1",
  "mg3",
  "dopa",
  "ctf",
  "music",
]);

const SECRET_FILE = /\.(pem|key|crt)$/i;
const ENV_FILE = /^(\.env(\..*)?|\.dev\.vars)$/;

/** Whether a repository path is on the allowlist (before the deny check). */
export function Client_Allowed(path) {
  if (CLIENT_FILES.includes(path)) return true;
  return CLIENT_DIRS.some((dir) => path.startsWith(dir));
}

/**
 * Why a path must never be deployed, or null if it may be. The allowlist
 * decides what is copied; this catches what should never have got onto it.
 */
export function Client_DenyReason(path) {
  if (path.length === 0 || path.startsWith("/") || path.includes("\\")) {
    return "not a relative repository path";
  }
  const parts = path.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) {
    return "not a normalised path";
  }
  const name = parts[parts.length - 1];
  if (/\.pak$/i.test(name)) return "a pak (no game data is deployed)";
  for (const dir of parts.slice(0, -1)) {
    if (DENIED_DIRS.has(dir.toLowerCase())) {
      return "registered data or CD rips (" + dir + "/)";
    }
  }
  if (SECRET_FILE.test(name) || ENV_FILE.test(name)) {
    return "a key, certificate or env file";
  }
  if (parts.some((part) => part.startsWith("."))) return "a dotfile";
  return null;
}

/**
 * The files to deploy from git's list of tracked paths: { files, denied,
 * missing }. denied lists allowlisted paths that failed the deny check, with
 * the reason; missing lists CLIENT_FILES that git doesn't track. The build
 * goes ahead only when both are empty.
 */
export function Client_SelectFiles(tracked) {
  const files = [];
  const denied = [];
  for (const path of tracked) {
    if (Client_Allowed(path) === false) continue;
    const reason = Client_DenyReason(path);
    if (reason !== null) denied.push({ path, reason });
    else files.push(path);
  }
  files.sort();
  const missing = CLIENT_FILES.filter((path) => files.includes(path) === false);
  return { files, denied, missing };
}

/**
 * Paths found in dist/ that shouldn't be there: denied, or not among the
 * selected files. A count mismatch with no stray means a selected file is
 * missing, which the caller reports.
 */
export function Client_CheckDist(landed, files) {
  const selected = new Set(files);
  return landed.filter((path) =>
    Client_DenyReason(path) !== null || selected.has(path) === false
  );
}

/** Whether a selected file goes into the bundle instead of being copied. */
export function Client_IsBundleInput(path) {
  return path === CLIENT_BUNDLE || path.startsWith("src/");
}

/**
 * `deno bundle`'s arguments, writing to out. Every specifier in the page's
 * import map stays external: the page loads the vendored file at run time, so
 * three keeps its own URL in the browser's cache across engine deploys.
 * --no-config keeps deno.json's imports out (they map three to the server's
 * shim); with them gone, a bare import the page doesn't map fails the build.
 */
export function Client_BundleArgs(indexHtml, out) {
  const json = /<script type="importmap">([\s\S]*?)<\/script>/.exec(indexHtml);
  if (json === null) throw new Error("index.html has no import map");
  const external = [];
  for (const specifier of Object.keys(JSON.parse(json[1]).imports)) {
    external.push("--external", specifier);
  }
  return [
    "bundle",
    "--no-config",
    "--no-lock",
    "--platform",
    "browser",
    "--minify",
    "--sourcemap=linked",
    ...external,
    "-o",
    out,
    CLIENT_BUNDLE,
  ];
}

/**
 * The names of the files the bundle loads from beside itself. Throws on any
 * other use of import.meta: in one file, it no longer means the module it was
 * written in.
 */
export function Client_BundleFileURLs(bundle) {
  const names = [
    ...bundle.matchAll(
      /\bnew URL\(\s*["']\.\/([^"'/]+)["']\s*,\s*import\.meta\.url\s*\)/g,
    ),
  ].map((m) => m[1]);
  const uses = bundle.split("import.meta").length - 1;
  if (uses !== names.length) {
    throw new Error(
      "the bundle uses import.meta other than to load a file beside itself",
    );
  }
  return names;
}

/**
 * map with each source named by its repository path: the bundler writes paths
 * relative to mapURL, which name the build machine's folders when that is
 * outside the repository. Throws if a source isn't one of inputs, so nothing
 * git doesn't track gets into the bundle.
 */
export function Client_SourceMap(map, mapURL, rootURL, inputs) {
  const paths = new Map(
    inputs.map((path) => [new URL(path, rootURL).href, path]),
  );
  const sources = map.sources.map((source) => {
    const path = paths.get(new URL(source, mapURL).href);
    if (path === undefined) {
      throw new Error(
        "the bundle holds a file the build didn't select: " +
          source,
      );
    }
    return path;
  });
  return { ...map, sources };
}

/** Subresource integrity of bytes: sha384-<base64>. */
export async function Client_Integrity(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-384", bytes));
  return "sha384-" + btoa(String.fromCharCode(...digest));
}

/**
 * The URL a built page loads the bundle from, with part of its hash. sw.js
 * caches by URL, so a page never gets the copy cached for another build, which
 * its integrity would block. (A worker isn't given a script tag's integrity to
 * check: Chromium's FetchEvent.request.integrity is empty.)
 */
export function Client_BundleURL(integrity) {
  const version = integrity.slice("sha384-".length, "sha384-".length + 16)
    .replaceAll("+", "-").replaceAll("/", "_");
  return CLIENT_BUNDLE + "?v=" + version;
}

/** text with its one occurrence of find replaced. */
function replaceOnce(text, find, replacement, what) {
  const parts = text.split(find);
  if (parts.length !== 2) throw new Error(what);
  return parts.join(replacement);
}

/**
 * index.html with the script tag that loads the bundle naming its versioned
 * URL and its integrity.
 */
export function Client_IndexHtml(indexHtml, integrity) {
  const tag = (src) => '<script type="module" src="' + src + '"';
  return replaceOnce(
    indexHtml,
    tag(CLIENT_BUNDLE) + ">",
    tag(Client_BundleURL(integrity)) + ' integrity="' + integrity + '">',
    "index.html doesn't load " + CLIENT_BUNDLE + " once",
  );
}

/**
 * sw.js precaching the URL the built page loads, so an install doesn't also
 * download the bundle under its plain name.
 */
export function Client_ServiceWorker(sw, integrity) {
  const entry = (url) => '\n  "' + url + '",\n';
  return replaceOnce(
    sw,
    entry(CLIENT_BUNDLE),
    entry(Client_BundleURL(integrity)),
    "sw.js doesn't precache " + CLIENT_BUNDLE + " once",
  );
}

/** Hex SHA-256 of bytes. */
export async function Client_Sha256(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The headers file Workers static assets read from the assets folder. */
export const CLIENT_HEADERS_FILE = "_headers";

// Sources the page needs beyond its own origin: the Turnstile widget's script
// and iframe (src/turnstile.js); the libraries are in static/vendor/.
// connect-src stays open to any https: or wss: host because ?server= may name
// any lobby, and WebTransport connects over https:. Styles allow inline: index.html has a <style> block, and touch
// controls style their elements. 'wasm-unsafe-eval' lets the page compile
// WebAssembly (libopenmpt, which plays tracker music); it doesn't allow
// eval() or new Function() for JavaScript.
const CSP_SCRIPT_HOSTS = ["https://challenges.cloudflare.com"];
const CSP_FRAME_HOSTS = ["https://challenges.cloudflare.com"];

/** The inline <script> bodies in an HTML page, as written. */
export function Client_InlineScripts(html) {
  const scripts = [];
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (/\bsrc\s*=/i.test(m[1])) continue;
    scripts.push(m[2]);
  }
  return scripts;
}

/** CSP source for a script body: 'sha256-<base64>'. */
export async function Client_ScriptHash(text) {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)),
  );
  return "'sha256-" + btoa(String.fromCharCode(...digest)) + "'";
}

/**
 * The _headers file for dist/: security headers on every response, with a
 * Content-Security-Policy whose script-src lists a hash of each inline
 * script in index.html (the import map and the service worker's
 * registration), so editing either updates the policy at the next build.
 */
export async function Client_Headers(indexHtml) {
  const hashes = [];
  for (const script of Client_InlineScripts(indexHtml)) {
    hashes.push(await Client_ScriptHash(script));
  }
  const csp = [
    "default-src 'self'",
    ["script-src 'self' 'wasm-unsafe-eval'", ...CSP_SCRIPT_HOSTS, ...hashes]
      .join(" "),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "connect-src 'self' https: wss:",
    ["frame-src", ...CSP_FRAME_HOSTS].join(" "),
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
  return [
    "# Generated by build.js: edit it there, not here",
    "/*",
    "  Content-Security-Policy: " + csp,
    "  X-Content-Type-Options: nosniff",
    "  X-Frame-Options: DENY",
    "  Referrer-Policy: strict-origin-when-cross-origin",
    "  Cross-Origin-Opener-Policy: same-origin",
    "  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    "  Strict-Transport-Security: max-age=31536000",
    "",
  ].join("\n");
}

async function git(root, args) {
  const out = await new Deno.Command("git", {
    args,
    cwd: root,
    stderr: "inherit",
  })
    .output();
  if (out.success === false) {
    throw new Error("git " + args.join(" ") + " failed");
  }
  return new TextDecoder().decode(out.stdout);
}

function fail(message) {
  console.error("client-build: " + message);
  Deno.exit(1);
}

async function listDist(dist, prefix, out) {
  for await (const entry of Deno.readDir(new URL(prefix, dist))) {
    const path = prefix + entry.name;
    if (entry.isDirectory) await listDist(dist, path + "/", out);
    else out.push(path);
  }
  return out;
}

/** Throws if dist/ has a file over the asset limit; returns its size. */
async function checkSize(url, path) {
  const size = (await Deno.stat(url)).size;
  if (size > CLIENT_MAX_FILE_BYTES) {
    fail(path + " is " + size + " bytes, over the 25 MiB asset limit");
  }
  return size;
}

/**
 * Writes the minified bundle and its source map to dist/, and checks them.
 * inputs lists the selected files the bundle may be made from. Returns the
 * bundle's text.
 */
async function bundle(root, dist, indexHtml, inputs) {
  const out = await new Deno.Command("deno", {
    args: Client_BundleArgs(
      indexHtml,
      "cloudflare/client/dist/" + CLIENT_BUNDLE,
    ),
    cwd: root,
    env: { NO_COLOR: "1" },
    stderr: "piped",
  }).output();
  const log = new TextDecoder().decode(out.stderr);
  // A warning leaves a bundle that is wrong at run time, with exit code 0
  if (out.success === false || /^bundler warning:/m.test(log)) {
    fail("deno bundle failed:\n" + log);
  }

  const mapURL = new URL(CLIENT_BUNDLE_MAP, dist);
  const map = Client_SourceMap(
    JSON.parse(await Deno.readTextFile(mapURL)),
    mapURL,
    root,
    inputs,
  );
  await Deno.writeTextFile(mapURL, JSON.stringify(map));
  return await Deno.readTextFile(new URL(CLIENT_BUNDLE, dist));
}

async function main() {
  const root = new URL("../../", import.meta.url);
  const dist = new URL("./dist/", import.meta.url);
  const allowDirty = Deno.args.includes("--allow-dirty");

  const tracked = (await git(root, ["ls-files", "-z"])).split("\0")
    .filter((path) => path.length > 0);
  const { files, denied, missing } = Client_SelectFiles(tracked);
  if (denied.length > 0) {
    fail(
      "refusing to deploy:\n" +
        denied.map((d) => "  " + d.path + ": " + d.reason).join("\n"),
    );
  }
  if (missing.length > 0) fail("not tracked by git: " + missing.join(", "));

  if (allowDirty === false) {
    const dirty = await git(root, [
      "status",
      "--porcelain",
      "--untracked-files=no",
      "--",
      ...CLIENT_FILES,
      ...CLIENT_DIRS,
    ]);
    if (dirty.length > 0) {
      fail(
        "client files have uncommitted changes (commit them, or pass " +
          "--allow-dirty):\n" + dirty,
      );
    }
  }

  try {
    await Deno.remove(dist, { recursive: true });
  } catch (e) {
    if ((e instanceof Deno.errors.NotFound) === false) throw e;
  }

  // [path in the repository, path in dist/]
  const copies = files.filter((path) => Client_IsBundleInput(path) === false)
    .map((path) => [path, path]);
  for (const path of CLIENT_WORKERS) {
    if (files.includes(path) === false) fail("not tracked by git: " + path);
    copies.push([path, path.slice(path.lastIndexOf("/") + 1)]);
  }

  await Deno.mkdir(dist, { recursive: true });
  for (const [source, path] of copies) {
    const from = new URL(source, root);
    const to = new URL(path, dist);
    await Deno.mkdir(new URL(".", to), { recursive: true });
    try {
      await Deno.copyFile(from, to);
    } catch (e) {
      if (e instanceof Deno.errors.NotFound) fail(source + " is missing");
      throw e;
    }
  }

  const indexURL = new URL("index.html", dist);
  const indexHtml = await Deno.readTextFile(indexURL);
  const code = await bundle(
    root,
    dist,
    indexHtml,
    files.filter(Client_IsBundleInput),
  );
  for (const name of Client_BundleFileURLs(code)) {
    if (copies.some(([, path]) => path === name) === false) {
      fail("the bundle loads " + name + ": add its source to CLIENT_WORKERS");
    }
  }
  const integrity = await Client_Integrity(new TextEncoder().encode(code));
  const page = Client_IndexHtml(indexHtml, integrity);
  await Deno.writeTextFile(indexURL, page);
  const swURL = new URL("sw.js", dist);
  await Deno.writeTextFile(
    swURL,
    Client_ServiceWorker(await Deno.readTextFile(swURL), integrity),
  );
  await Deno.writeTextFile(
    new URL(CLIENT_HEADERS_FILE, dist),
    await Client_Headers(page),
  );

  // Check what actually landed in dist/, not just what was meant to
  const expected = [
    ...copies.map(([, path]) => path),
    CLIENT_BUNDLE,
    CLIENT_BUNDLE_MAP,
    CLIENT_HEADERS_FILE,
  ];
  const landed = (await listDist(dist, "", [])).sort();
  const strays = Client_CheckDist(landed, expected);
  if (strays.length > 0 || landed.length !== expected.length) {
    fail("dist/ doesn't match the allowlist: " + strays.join(", "));
  }

  let bytes = 0;
  for (const path of landed) {
    bytes += await checkSize(new URL(path, dist), path);
  }
  console.log(
    "client-build: " + landed.length + " files, " +
      (bytes / (1024 * 1024)).toFixed(1) + " MiB in cloudflare/client/dist/ (" +
      CLIENT_BUNDLE + " " + code.length + " characters)",
  );
}

if (import.meta.main) await main();
