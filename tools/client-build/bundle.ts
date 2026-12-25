// What the client build does with Vite's output (build.ts): which files are
// bundle inputs and which emitted files may ship, source maps rewritten to
// name repository paths, the service worker's precache and build id, and the
// _headers file with its CSP hashes and caching rules.

import { Client_Sha256 } from "./game_ship.ts";
import { Client_DenyReason, CLIENT_PAKS, CLIENT_WEB } from "./policy.ts";

/**
 * The engine's entry point: its repository path, and the URL sw.js's SHELL
 * names it by before a build replaces it (apps/web/index.html loads it as
 * src/main.ts, which the dev server serves at /apps/web/src/main.ts).
 */
export const CLIENT_BUNDLE = "apps/web/src/main.ts";

/**
 * The Content-Type _headers gives the paks. Cloudflare compresses a
 * response only when its type is on a fixed list, which has no
 * application/octet-stream; this is the list's type for opaque binary data.
 * The engine reads the bytes and ignores the type.
 */
export const CLIENT_PAK_TYPE = "application/x-protobuf";

const VITE_ASSET = /^assets\/[^/]+\.(js|js\.map|css|css\.map|wasm)$/;
const CACHE_NAME_RE = /(const CACHE_NAME = "icaro-v\d+)(";)/;

/**
 * Whether a selected file is consumed by Vite (or replaced by its output)
 * rather than copied raw into dist/.
 */
export function Client_IsBundleInput(path: string): boolean {
  return path === CLIENT_BUNDLE || path === CLIENT_WEB + "index.html" ||
    path.startsWith("src/") || path.startsWith(CLIENT_WEB + "src/") ||
    path.startsWith("apps/headless/agent/") ||
    path.startsWith("vendor/");
}

/** Whether a path emitted by Vite is allowed in dist/. */
export function Client_IsViteAsset(path: string): boolean {
  if (Client_DenyReason(path) !== null) return false;
  return path === "index.html" || VITE_ASSET.test(path);
}

/** Arguments for `deno run` of the Vite production build. The version is
 * deno.json's `vite` import. */
export function Client_ViteArgs(): string[] {
  return [
    "run",
    "-A",
    "vite",
    "build",
    "--config",
    "vite.config.ts",
  ];
}

/** The npm packages the page bundles (deno.json, THIRD_PARTY.md) */
export const BUNDLED_PACKAGES = ["three", "lean-qr", "fflate"];
const DENO_STORE = "/node_modules/.deno/";

/** What the build reads of a source map; the rest passes through. */
export interface SourceMap {
  sources: string[];
}

/**
 * map with each source named by its repository path: the bundler writes paths
 * relative to mapURL, which name the build machine's folders when that is
 * outside the repository. Throws if a source isn't one of inputs (or Vite's
 * empty browser external stub), so nothing git doesn't track gets into the
 * bundle.
 */
export function Client_SourceMap<T extends SourceMap>(
  map: T,
  mapURL: URL | string,
  rootURL: URL,
  inputs: string[],
): T {
  const paths = new Map(
    inputs.map((path) => [new URL(path, rootURL).href, path]),
  );
  const sources = map.sources.map((source) => {
    if (
      source === "__vite-browser-external" ||
      source.endsWith("/__vite-browser-external")
    ) {
      return "__vite-browser-external";
    }
    const resolved = new URL(source, mapURL).href;
    const path = paths.get(resolved);
    if (path !== undefined) {
      return path;
    }
    // On Windows Vite writes a Worker's sources with more ../ than there are
    // folders, so they resolve outside the repository. Read the rest as a
    // repository path; it still has to be one of inputs.
    const fromRoot = source.replace(/^(?:\.\.\/)+/, "");
    if (paths.get(new URL(fromRoot, rootURL).href) === fromRoot) {
      return fromRoot;
    }
    for (const name of BUNDLED_PACKAGES) {
      const prefix = new URL("node_modules/" + name + "/", rootURL).href;
      if (resolved.startsWith(prefix)) {
        const rel = "node_modules/" + name + "/" +
          resolved.slice(prefix.length);
        if (Client_DenyReason(rel) === null) return rel;
      }
      // Deno's node_modules/<name> is a symlink into node_modules/.deno/, and
      // a package's own dependencies are only there. Vite records the real
      // path. Name it as node_modules/<name>/ so the map matches the allowlist
      // and doesn't record the store layout.
      const marker = "/node_modules/" + name + "/";
      const markerAt = resolved.lastIndexOf(marker);
      if (resolved.includes(DENO_STORE) === true && markerAt !== -1) {
        const rel = "node_modules/" + name + "/" +
          resolved.slice(markerAt + marker.length);
        if (Client_DenyReason(rel) === null) return rel;
      }
    }
    throw new Error(
      "the bundle holds a file the build didn't select: " +
        source,
    );
  });
  return { ...map, sources };
}

/**
 * The Workers and worklets Vite emits beside the page's own assets, which the
 * service worker precaches so they also work offline: the hidden-tab host
 * tick, the tracker music, the underwater sound filter, a program's queued audio
 * and the local server. Each is loaded by URL at run time, so the
 * build fails if one is missing rather than ship a client that silently loses
 * it offline.
 */
export const CLIENT_WORKER_ASSETS = Object.freeze([
  "host_tick_worker",
  "bgm_tracker_worklet",
  "waterfx_worklet",
  "stream_worklet",
  "server_worker",
]);

/**
 * The emitted files of CLIENT_WORKER_ASSETS among viteFiles (paths in dist/):
 * { assets, missing }, missing the names Vite emitted nothing for.
 */
export function Client_WorkerAssets(
  viteFiles: string[],
): { assets: string[]; missing: string[] } {
  const assets: string[] = [];
  const missing: string[] = [];
  for (const name of CLIENT_WORKER_ASSETS) {
    const prefix = "assets/" + name + "-";
    const found = viteFiles.filter((path) =>
      path.startsWith(prefix) && path.endsWith(".js") &&
      path.includes("/", prefix.length) === false
    );
    if (found.length === 0) missing.push(name);
    assets.push(...found);
  }
  return { assets, missing };
}

/**
 * Paths under assets/ that a built index.html loads on startup (module scripts
 * and modulepreload links). Throws if none are found.
 */
export function Client_IndexAssets(indexHtml: string): string[] {
  const assets: string[] = [];
  for (const m of indexHtml.matchAll(/<(script|link)\b([^>]*)>/gi)) {
    const tag = m[1].toLowerCase();
    const attrs = m[2];
    let match: RegExpExecArray | null = null;
    if (tag === "script") {
      match = /\bsrc="(?:\.\/)?(assets\/[^"]+)"/i.exec(attrs);
    } else if (/\brel="modulepreload"/i.test(attrs)) {
      match = /\bhref="(?:\.\/)?(assets\/[^"]+)"/i.exec(attrs);
    }
    if (match !== null && assets.includes(match[1]) === false) {
      assets.push(match[1]);
    }
  }
  if (assets.length === 0) {
    throw new Error("built index.html loads no assets/ scripts");
  }
  return assets;
}

/** text with its one occurrence of find replaced. */
export function Client_ReplaceOnce(
  text: string,
  find: string,
  replacement: string,
  what: string,
): string {
  const parts = text.split(find);
  if (parts.length !== 2) throw new Error(what);
  return parts.join(replacement);
}

/**
 * sw.js updated for a production build: replaces CLIENT_BUNDLE in SHELL with the
 * content-hashed entry/preload assets, and appends buildId to CACHE_NAME so
 * stale deploy caches are purged automatically on activate.
 */
export function Client_ServiceWorker(
  sw: string,
  assets: string[],
  buildId: string,
): string {
  if (assets.length === 0) {
    throw new Error("sw.js needs at least one built asset to precache");
  }
  if (/^[a-z0-9_-]+$/i.test(buildId) === false) {
    throw new Error("invalid buildId: " + buildId);
  }
  const replacement = "\n" +
    assets.map((url) => '  "' + url + '",').join("\n") +
    "\n";
  const withShell = Client_ReplaceOnce(
    sw,
    '\n  "' + CLIENT_BUNDLE.slice(CLIENT_WEB.length) + '",\n',
    replacement,
    "sw.js doesn't precache " + CLIENT_BUNDLE + " once",
  );
  if (CACHE_NAME_RE.test(withShell) === false) {
    throw new Error("sw.js has no CACHE_NAME declaration");
  }
  return withShell.replace(CACHE_NAME_RE, "$1-" + buildId + "$2");
}

/**
 * The id in CACHE_NAME: a hash of the built page and the names of the files
 * Vite emitted (paths in dist/, in any order).
 */
export async function Client_BuildId(
  page: string,
  viteFiles: string[],
): Promise<string> {
  const text = page + "\n" + viteFiles.toSorted().join("\n");
  return (await Client_Sha256(new TextEncoder().encode(text))).slice(0, 12);
}

/** The headers file Workers static assets read from the assets folder. */
export const CLIENT_HEADERS_FILE = "_headers";

// Sources the page needs beyond its own origin: the Turnstile widget's script
// and iframe (src/platform/browser/turnstile.ts). connect-src allows any https:
// or wss: host because ?server= may name any lobby. Styles allow inline: index.html has a <style> block, and touch
// controls style their elements. 'wasm-unsafe-eval' lets the page compile
// WebAssembly (libopenmpt and zip.js); it doesn't allow eval() or new
// Function() for JavaScript.
const CSP_SCRIPT_HOSTS = ["https://challenges.cloudflare.com"];
const CSP_FRAME_HOSTS = ["https://challenges.cloudflare.com"];

/** The inline <script> bodies in an HTML page, as written. */
export function Client_InlineScripts(html: string): string[] {
  const scripts: string[] = [];
  for (
    const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\b[^>]*>/gi)
  ) {
    if (/\bsrc\s*=/i.test(m[1])) continue;
    scripts.push(m[2]);
  }
  return scripts;
}

/** CSP source for a script body: 'sha256-<base64>'. */
export async function Client_ScriptHash(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return "'sha256-" + new Uint8Array(digest).toBase64() + "'";
}

/** The _headers rules that give paks (paths in dist/) CLIENT_PAK_TYPE. */
export function Client_PakHeaders(paks: string[]): string {
  return paks.flatMap((path) => [
    "/" + path,
    "  Content-Type: " + CLIENT_PAK_TYPE,
    "",
  ]).join("\n");
}

/**
 * The _headers file for dist/: security headers on every response (with a
 * Content-Security-Policy whose script-src hashes any inline script in
 * indexHtml — none in the Vite production output), immutable caching for
 * content-hashed Vite bundles under /assets/*, and a compressible
 * Content-Type for Icaro's two paks.
 */
export async function Client_Headers(indexHtml: string): Promise<string> {
  const hashes: string[] = [];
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
    "# Generated by build.ts: edit it there, not here",
    "/*",
    "  Content-Security-Policy: " + csp,
    "  X-Content-Type-Options: nosniff",
    "  X-Frame-Options: DENY",
    "  Referrer-Policy: strict-origin-when-cross-origin",
    "  Cross-Origin-Opener-Policy: same-origin",
    "  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    "  Strict-Transport-Security: max-age=31536000",
    "",
    "/assets/*",
    "  Cache-Control: public, max-age=31536000, immutable",
    "",
    Client_PakHeaders(CLIENT_PAKS),
  ].join("\n");
}
