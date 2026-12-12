import { createReadStream } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname, extname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import {
  Desktop_IsAllowedGameFile,
  Desktop_ListingDir,
  DESKTOP_LOOSE_LISTING,
  Desktop_ParseRange,
  Desktop_SafePath,
} from "./desktop/paths.js";
import { Desktop_ListLooseFiles } from "./desktop/files.js";
import { DataDir_Get } from "./gamedata/data_dir.ts";
import { DataDir_Candidates } from "./gamedata/data_files.ts";
import { BASE_PAK_PATH } from "./base/gen/build.js";
import { Base_DevPak } from "./base/gen/dev_pak.js";
import { ENGINE_PAK_PATH, EnginePak_Build } from "./base/gen/engine_pak.js";
import {
  LauncherArt_Build,
  LauncherArt_Paths,
} from "./base/gen/launcher_art.js";
import { Base_ReadSources } from "./base/gen/sources.js";

const rootDir = fileURLToPath(new URL("./", import.meta.url));
const distAssetsDir = resolve(rootDir, "web/dist/assets");
const fromRoot = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));

/**
 * Adapts `web/index.html` for Vite:
 * - Strips the dev-only `<script type="importmap">` (and its comment) so Vite
 *   resolves bare specifiers directly and the production page has zero inline
 *   `<script>` tags. Source `web/index.html` keeps it as the list of vendored
 *   libraries and their integrity hashes.
 * - During builds, preserves `static/*` and `manifest.webmanifest` `<link>`
 *   hrefs at their canonical paths; `web/build/build.js` copies those
 *   git-tracked allowlisted files directly into `dist/`.
 */
function icaroHtmlPlugin(): Plugin {
  let isBuild = false;
  return {
    name: "icaro-html",
    configResolved(config) {
      isBuild = config.command === "build";
    },
    transformIndexHtml: {
      order: "pre",
      handler(html) {
        let out = html.replace(
          /\s*<!--(?:(?!-->)[\s\S])*?static\/vendor\/README\.md(?:(?!-->)[\s\S])*?-->\s*<script type="importmap">[\s\S]*?<\/script>/i,
          "",
        ).replace(
          /\s*<script type="importmap">[\s\S]*?<\/script>/i,
          "",
        );
        if (isBuild) {
          out = out.replace(
            /\bhref="(static\/[^"]+|manifest\.webmanifest)"/g,
            'data-icaro-static-href="$1"',
          );
        }
        return out;
      },
    },
  };
}

function icaroHtmlRestorePlugin(): Plugin {
  let isBuild = false;
  return {
    name: "icaro-html-restore",
    configResolved(config) {
      isBuild = config.command === "build";
    },
    transformIndexHtml: {
      order: "post",
      handler(html) {
        if (!isBuild) return html;
        return html.replace(
          /\bdata-icaro-static-href="([^"]+)"/g,
          'href="$1"',
        );
      },
    },
  };
}

/**
 * src/app/main.ts loads the engine (src/app/engine_start.ts and everything it pulls in,
 * three.js included) with a dynamic import() so the intro page doesn't wait
 * for it. Vite adds modulepreload links only for static imports, so this adds
 * links for the engine chunk and its static imports to the built index.html:
 * - the browser fetches them while it fetches the entry chunk, not after
 *   running it;
 * - web/build/bundle.js reads modulepreload links to fill sw.js's SHELL,
 *   so the install step precaches the engine and offline play still works.
 */
function icaroEnginePreloadPlugin(): Plugin {
  return {
    name: "icaro-engine-preload",
    transformIndexHtml: {
      order: "post",
      handler(html, ctx) {
        const bundle = ctx.bundle;
        if (bundle === undefined) return html;
        const engine = Object.values(bundle).find((item) =>
          item.type === "chunk" && item.isDynamicEntry &&
          item.facadeModuleId !== null &&
          item.facadeModuleId.replaceAll("\\", "/").endsWith(
            "src/app/engine_start.ts",
          )
        );
        if (engine === undefined || engine.type !== "chunk") {
          throw new Error("icaro-engine-preload: no engine_start chunk");
        }
        const files: string[] = [];
        const visit = (name: string) => {
          if (files.includes(name)) return;
          const chunk = bundle[name];
          if (chunk === undefined || chunk.type !== "chunk") return;
          files.push(name);
          for (const dep of chunk.imports) visit(dep);
        };
        visit(engine.fileName);
        const links = files
          .filter((file) =>
            html.includes(`href="./${file}"`) === false &&
            html.includes(`src="./${file}"`) === false
          )
          .map((file) =>
            `<link rel="modulepreload" crossorigin href="./${file}">`
          );
        if (links.length === 0) return html;
        return html.replace("</head>", `  ${links.join("\n  ")}\n</head>`);
      },
    },
  };
}

/** The path of a file, or of the file of the same name in another case. */
async function findFile(path: string): Promise<string | null> {
  try {
    if ((await stat(path)).isFile()) return path;
  } catch { /* try the other cases */ }
  try {
    const dir = dirname(path);
    const want = path.slice(dir.length + 1).toLowerCase();
    const name = (await readdir(dir)).find((n) => n.toLowerCase() === want);
    if (name === undefined) return null;
    const found = resolve(dir, name);
    return (await stat(found)).isFile() ? found : null;
  } catch {
    return null;
  }
}

const GAME_CONTENT_TYPES: Record<string, string> = {
  ".json": "application/json",
  ".txt": "text/plain; charset=utf-8",
  ".zip": "application/zip",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ogg": "audio/ogg",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
};

/**
 * Answers a GET or HEAD for a file of size bytes, with HTTP Range as the
 * engine's pak reads need. send writes bytes start to end (inclusive) and ends
 * the response.
 */
function sendRanged(
  req: IncomingMessage,
  res: ServerResponse,
  size: number,
  contentType: string,
  send: (start: number, end: number) => void,
): void {
  const range = Desktop_ParseRange(
    req.headers.range === undefined ? null : String(req.headers.range),
    size,
  );
  res.setHeader("accept-ranges", "bytes");
  res.setHeader("cache-control", "no-cache");
  res.setHeader("content-type", contentType);
  if (range === false) {
    res.statusCode = 416;
    res.setHeader("content-range", "bytes */" + size);
    res.end();
    return;
  }
  const start = range === null ? 0 : range.start;
  const end = range === null ? size - 1 : range.end;
  if (range !== null) {
    res.statusCode = 206;
    res.setHeader("content-range", `bytes ${start}-${end}/${size}`);
  }
  res.setHeader("content-length", String(end - start + 1));
  if (req.method === "HEAD" || size === 0) {
    res.end();
    return;
  }
  send(start, end);
}

/**
 * Icaro's own two paks in the dev server: answers /static/icaro/id1/pak0.pak
 * (?base=icaro) and /static/icaro/engine.pak with builds of base/ held in
 * memory (base/gen/dev_pak.js), each made on the first request and again
 * after base/ changes, so no task has to run first. progs.dat is the committed
 * base/qc/progs.dat: after a QuakeC change, run `deno task base-qc`. A change
 * to the generators in base/gen/ restarts the server, as they are imported
 * here. The preview server and the built client don't use this: client-build
 * writes the paks into dist/.
 */
function icaroBasePakPlugin(): Plugin {
  const baseDir = fromRoot("./base");
  return {
    name: "icaro-base-pak",
    apply: "serve",
    configureServer(server) {
      const log = server.config.logger;
      const paks = new Map([
        ["/static/" + BASE_PAK_PATH, Base_DevPak(baseDir)],
        ["/static/" + ENGINE_PAK_PATH, Base_DevPak(baseDir, EnginePak_Build)],
      ]);
      server.watcher.add(baseDir);
      server.watcher.on("all", (_event, file) => {
        if (resolve(file).startsWith(resolve(baseDir) + sep)) {
          for (const pak of paks.values()) pak.invalidate();
        }
      });
      server.middlewares.use(async (req, res, next) => {
        if (req.method !== "GET" && req.method !== "HEAD") return next();
        const pak = paks.get((req.url ?? "").split("?")[0]);
        if (pak === undefined) return next();
        try {
          const bytes = await pak.get();
          sendRanged(
            req,
            res,
            bytes.byteLength,
            "application/octet-stream",
            (start, end) => res.end(bytes.subarray(start, end + 1)),
          );
        } catch (e) {
          log.error("icaro-base-pak: " + (e as Error).message);
          res.statusCode = 500;
          res.end();
        }
      });
    },
  };
}

/**
 * Serves the launcher's art (base/gen/launcher_art.js: backdrops, icons and
 * launch images) in the dev and preview servers, each file drawn from base/
 * when first asked for. client-build writes the same files into dist/.
 */
function icaroArtPlugin(): Plugin {
  const paths = new Set(LauncherArt_Paths().map((path) => "/" + path));
  const built = new Map<string, Uint8Array>();
  const handler = (
    req: IncomingMessage,
    res: ServerResponse,
    next: () => void,
  ) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    const url = (req.url ?? "").split("?")[0];
    if (paths.has(url) === false) return next();
    try {
      let bytes = built.get(url);
      if (bytes === undefined) {
        const sources = Base_ReadSources(fromRoot("./base"));
        bytes = LauncherArt_Build(url.slice(1), sources) as Uint8Array;
        built.set(url, bytes);
      }
      const found = bytes;
      sendRanged(
        req,
        res,
        found.byteLength,
        "image/png",
        (start, end) => res.end(found.subarray(start, end + 1)),
      );
    } catch (e) {
      console.error("icaro-art: " + (e as Error).message);
      res.statusCode = 500;
      res.end();
    }
  };
  return {
    name: "icaro-art",
    configureServer(server) {
      server.middlewares.use(handler);
    },
    configurePreviewServer(server) {
      server.middlewares.use(handler);
    },
  };
}

/**
 * Serves the browser's /static/<game>/... URLs from the game data folder
 * outside the repository (gamedata/data_dir.ts: $ICARO_DATA, else ~/.quake) in
 * the dev and preview servers, so the page, src/core/pak/pak.ts and sw.js keep
 * their URLs. DataDir_Candidates maps them (id1's paks and loose files to
 * <data>/id1/, game directories and ?base= folders to <data>/<name>/). Only
 * game file extensions (and .zip) are served, GET and HEAD only, with HTTP
 * Range as the engine's pak reads need. What the data folder lacks falls
 * through to Vite, which serves the repository's own static/ files (the SVG
 * icon, screenshots, vendor). A game directory's icaro-files.json is the
 * listing of its loose files (desktop/files.js Desktop_ListLooseFiles), so
 * the engine knows which come before its paks; Icaro's base, which the dev
 * server builds in memory, has an empty one when the data folder has no
 * such directory.
 */
function icaroGameDataPlugin(): Plugin {
  let data: string | null = null;
  try {
    data = DataDir_Get();
  } catch (e) {
    console.warn("icaro-game-data: " + (e as Error).message);
  }
  const handler = async (
    req: IncomingMessage,
    res: ServerResponse,
    next: () => void,
  ) => {
    try {
      if (data === null || (req.method !== "GET" && req.method !== "HEAD")) {
        return next();
      }
      const pathname = (req.url ?? "").split("?")[0];
      if (pathname.startsWith("/static/") === false) return next();
      const path = Desktop_SafePath(pathname);
      if (path === null) return next();
      const rest = path.slice("static/".length);
      const listingDir = Desktop_ListingDir(path);
      if (listingDir !== null) {
        let body: string | null = null;
        // A game directory is never id1's subfolder (static/maps/ is id1's
        // maps, not a game called maps): only id1's own listing comes from it
        const candidates = DataDir_Candidates(rest, data).filter((path) =>
          listingDir === "" || path === data + rest
        );
        for (const candidate of candidates) {
          body = await Desktop_ListLooseFiles(
            candidate.slice(0, -DESKTOP_LOOSE_LISTING.length),
          );
          if (body !== null) break;
        }
        if (body === null && listingDir === dirname(BASE_PAK_PATH) + "/") {
          body = JSON.stringify({ files: [] });
        }
        if (body === null) return next();
        res.setHeader("Content-Type", "application/json");
        res.setHeader("Cache-Control", "no-cache");
        res.end(req.method === "HEAD" ? undefined : body);
        return;
      }
      if (
        Desktop_IsAllowedGameFile(rest) === false &&
        /\.zip$/i.test(rest) === false
      ) return next();
      let file: string | null = null;
      for (const candidate of DataDir_Candidates(rest, data)) {
        file = await findFile(candidate);
        if (file !== null) break;
      }
      if (file === null) return next();

      const found = file;
      sendRanged(
        req,
        res,
        (await stat(found)).size,
        GAME_CONTENT_TYPES[extname(found).toLowerCase()] ??
          "application/octet-stream",
        (start, end) => {
          createReadStream(found, { start, end })
            .on("error", () => res.destroy())
            .pipe(res);
        },
      );
    } catch {
      next();
    }
  };
  return {
    name: "icaro-game-data",
    configureServer(server) {
      server.middlewares.use(handler);
    },
    configurePreviewServer(server) {
      server.middlewares.use(handler);
    },
  };
}

/** Each AudioWorklet module and the file that loads it by URL */
const AUDIO_WORKLETS = [
  {
    worklet: "src/platform/browser/audio/bgm_tracker_worklet.ts",
    loader: "src/platform/browser/audio/bgm_tracker.ts",
  },
  {
    worklet: "src/core/sound/snd_waterfx_worklet.ts",
    loader: "src/core/sound/snd_dma.ts",
  },
  {
    worklet: "src/core/sound/snd_stream_worklet.ts",
    loader: "src/core/sound/snd_stream.ts",
  },
];

/**
 * Bundles each of `AUDIO_WORKLETS` as a standalone content-hashed AudioWorklet
 * chunk with sourcemaps and rewrites the URL in its loader during production
 * builds, while keeping unbundled ESM working under the dev server and Deno
 * tests.
 */
function icaroAudioWorkletPlugin(): Plugin {
  let isBuild = false;
  const refIds = new Map<string, string>();
  return {
    name: "icaro-audio-worklet",
    configResolved(config) {
      isBuild = config.command === "build";
    },
    buildStart() {
      if (!isBuild) return;
      for (const { worklet, loader } of AUDIO_WORKLETS) {
        refIds.set(
          loader,
          this.emitFile({
            type: "chunk",
            id: fromRoot(`./${worklet}`),
            name: worklet.slice(worklet.lastIndexOf("/") + 1, -".ts".length),
          }),
        );
      }
    },
    transform(code, id) {
      if (!isBuild) return null;
      const path = id.replaceAll("\\", "/");
      const entry = AUDIO_WORKLETS.find((w) => path.endsWith(w.loader));
      if (entry === undefined) return null;
      const file = entry.worklet.slice(entry.worklet.lastIndexOf("/") + 1);
      const needle = `new URL("./${file}", import.meta.url).href`;
      if (!code.includes(needle)) return null;
      return {
        code: code.replace(
          needle,
          `import.meta.ROLLUP_FILE_URL_${refIds.get(entry.loader)}`,
        ),
        map: null,
      };
    },
  };
}

export default defineConfig({
  // web/ is what the site serves at its root (index.html, sw.js, the manifest
  // and static/); the page's modules are in src/, outside it
  root: fromRoot("./web"),
  cacheDir: fromRoot("./node_modules/.vite"),
  base: "./",
  // No SPA fallback: a missing file must be a 404, as from the client Worker
  // (not_found_handling "none"). The engine probes for loose game files
  // before its paks, and index.html served for a missing maps/*.bsp would be
  // read as the map.
  appType: "mpa",
  publicDir: false,
  plugins: [
    icaroHtmlPlugin(),
    icaroHtmlRestorePlugin(),
    icaroEnginePreloadPlugin(),
    icaroAudioWorkletPlugin(),
    // before the data folder, whose pak may be an older build
    icaroBasePakPlugin(),
    // before the data folder, which a loose file of the same name is in
    icaroArtPlugin(),
    icaroGameDataPlugin(),
  ],
  resolve: {
    alias: [
      // web/index.html loads ../src/app/main.ts, which the browser asks for as
      // /src/app/main.ts. Everything it imports is outside Vite's root (web/),
      // so it loads as /@fs/<checkout>/src/...; this alias is for the entry
      // alone, so that a script importing another /src/ URL gets a 404 rather
      // than a second copy of the module (tools/browser/lib.js devSrcUrl).
      {
        find: /^\/src\/app\/main\.ts(?=$|\?)/,
        replacement: fromRoot("./src/app/main.ts"),
      },
      // Route bare "three" to three/webgpu so Vite never bundles the unused
      // legacy WebGLRenderer + GLSL ShaderLib alongside WebGPURenderer + TSL.
      {
        find: /^three$/,
        replacement: fromRoot("./node_modules/three/build/three.webgpu.js"),
      },
      {
        find: "nipplejs",
        replacement: fromRoot("./web/static/vendor/nipplejs-1.0.4/index.mjs"),
      },
      {
        find: "@zip.js/zip.js",
        replacement: fromRoot(
          "./web/static/vendor/zip.js-2.25.0/zip-core-external.min.js",
        ),
      },
      {
        find: "libopenmpt",
        replacement: fromRoot(
          "./web/static/vendor/chiptune3-0.8.10/libopenmpt.worklet.js",
        ),
      },
    ],
  },
  worker: {
    format: "es",
    rolldownOptions: {
      output: {
        // Vite's worker sub-build computes relative sourcemap paths from a
        // temporary dist/assets/ depth instead of web/dist/assets/.
        // Rebase real repository files onto distAssetsDir so Client_SourceMap
        // verifies every worker input identically to main chunks.
        sourcemapPathTransform(rel) {
          const abs = resolve(rootDir, rel.replace(/^(\.\.\/)+/, ""));
          return relative(distAssetsDir, abs).replaceAll("\\", "/");
        },
      },
    },
  },
  build: {
    // Relative to root (web/): the dev server's dependency scan skips the
    // output folder by this name, which an absolute path wouldn't match.
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: true,
    assetsInlineLimit: 0,
    target: "es2026",
    // Vite's CSS minifier names no ES year after 2025 and would take
    // build.target; "esnext" keeps the CSS as written.
    cssTarget: "esnext",
    // Native modulepreload at build.target. Skips the entry polyfill;
    // the dynamic-import helper checks support at runtime instead.
    modulePreload: { polyfill: false },
    // Gzip of the three and engine chunks dominates the build.
    reportCompressedSize: false,
    chunkSizeWarningLimit: 2000,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: "three",
              test: /node_modules\/three\//,
            },
          ],
        },
      },
    },
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    // Setting allow disables the workspace search. deno.json's workspace
    // field would allow this repo from root web/; name it here.
    fs: { allow: [rootDir] },
    // Relative to root (web/). The intro entry only: engine_start is the
    // rest of the graph.
    warmup: {
      clientFiles: ["../src/app/main.ts"],
    },
  },
});
