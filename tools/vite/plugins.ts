// Vite plugins for the dev server and the client build. vite.config.ts stays
// a thin defineConfig. Paths are from the repository root, not this folder.

import { createReadStream } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname, extname, posix, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";
import {
  Serve_IsAllowedGameFile,
  Serve_ListingDir,
  Serve_ListLooseFiles,
  SERVE_LOOSE_LISTING,
  Serve_ParseRange,
  Serve_SafePath,
} from "../../src/platform/deno/serve_files.ts";
import { DataDir_Get } from "../../src/platform/deno/data_dir.ts";
import { DataDir_Candidates } from "../../src/platform/deno/data_files.ts";
import { BASE_PAK_PATH } from "../../content/base/gen/build.js";
import { Base_DevPak } from "../../content/base/gen/dev_pak.js";
import {
  ENGINE_PAK_PATH,
  EnginePak_Build,
} from "../../content/base/gen/engine_pak.js";
import {
  LauncherArt_Build,
  LauncherArt_Paths,
} from "../../content/base/gen/launcher_art.js";
import { Base_ReadSources } from "../../content/base/gen/sources.ts";
import {
  Client_LibraryLicences,
  CLIENT_LICENCES_FILE,
  Client_LicencesText,
} from "../client-build/licences.ts";

export const rootDir = fileURLToPath(new URL("../../", import.meta.url));
export const distAssetsDir = resolve(rootDir, "apps/web/dist/assets");
export const fromRoot = (rel: string) =>
  fileURLToPath(new URL(rel, new URL("../../", import.meta.url)));

/**
 * Adapts `apps/web/index.html` for Vite:
 * - Strips the dev-only `<script type="importmap">` (and its comment) so Vite
 *   resolves bare specifiers directly and the production page has zero inline
 *   `<script>` tags. Source `apps/web/index.html` keeps it as the list of vendored
 *   libraries and their integrity hashes.
 * - During builds, preserves `static/*` and `manifest.webmanifest` `<link>`
 *   hrefs at their canonical paths; `tools/client-build/build.ts` copies those
 *   git-tracked allowlisted files directly into `dist/`.
 */
export function icaroHtmlPlugin(): Plugin {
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
          /\s*<!--(?:(?!-->)[\s\S])*?vendor\/README\.md(?:(?!-->)[\s\S])*?-->\s*<script type="importmap">[\s\S]*?<\/script>/i,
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

export function icaroHtmlRestorePlugin(): Plugin {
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
 * apps/web/src/main.ts loads the engine (apps/web/src/engine_start.ts and everything it pulls in,
 * three.js included) and the games (client_registry.ts) with a dynamic import()
 * so the intro page doesn't wait for them. Vite adds modulepreload links only
 * for static imports, so this adds links for every chunk the entry imports
 * dynamically, all of which every start awaits, and their static imports to the
 * built index.html:
 * - the browser fetches them while it fetches the entry chunk, not after
 *   running it;
 * - tools/client-build/bundle.ts reads modulepreload links to fill sw.js's SHELL,
 *   so the install step precaches them all and offline play still works, also on
 *   the first visit after a deploy.
 */
export function icaroEnginePreloadPlugin(): Plugin {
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
            "apps/web/src/engine_start.ts",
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
        for (const item of Object.values(bundle)) {
          if (item.type !== "chunk" || item.isEntry === false) continue;
          for (const name of item.dynamicImports) visit(name);
        }
        if (files.includes(engine.fileName) === false) {
          throw new Error(
            "icaro-engine-preload: the entry has no engine_start",
          );
        }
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
  const range = Serve_ParseRange(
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
 * The licence texts in the dev server, which the launcher links;
 * tools/client-build/build.ts writes them into dist/.
 */
export function icaroLicencesPlugin(): Plugin {
  return {
    name: "icaro-licences",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use("/" + CLIENT_LICENCES_FILE, async (_req, res) => {
        try {
          const vendored = await readdir(fromRoot("./vendor"), {
            recursive: true,
          });
          const read = (path: string) =>
            readFile(fromRoot("./" + path), "utf8");
          const text = Client_LicencesText(
            await read("LICENSE"),
            await Client_LibraryLicences(
              vendored.map((path) => "vendor/" + path.replaceAll("\\", "/")),
              read,
            ),
            null,
          );
          res.setHeader("content-type", "text/plain; charset=utf-8");
          res.end(text);
        } catch (e) {
          server.config.logger.error("icaro-licences: " + (e as Error).message);
          res.statusCode = 500;
          res.end();
        }
      });
    },
  };
}

/**
 * Icaro's own two paks in the dev server: answers /static/icaro/icaro/pak0.pak
 * (?base=icaro) and /static/icaro/engine.pak with builds of content/base/ held in
 * memory (content/base/gen/dev_pak.js), each made on the first request and again
 * after content/base/ changes, so no task has to run first. progs.dat is the committed
 * content/base/qc/progs.dat: after a QuakeC change, run `deno task base-qc`. A change
 * to the generators in content/base/gen/ restarts the server, as they are imported
 * here. The preview server and the built client don't use this: client-build
 * writes the paks into dist/.
 */
export function icaroBasePakPlugin(): Plugin {
  const baseDir = fromRoot("./content/base");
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
 * Serves the launcher's art (content/base/gen/launcher_art.js: backdrops, icons and
 * launch images) in the dev and preview servers, each file drawn from content/base/
 * when first asked for. client-build writes the same files into dist/.
 */
export function icaroArtPlugin(): Plugin {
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
        const sources = Base_ReadSources(fromRoot("./content/base"));
        bytes = LauncherArt_Build(url.slice(1), sources) as Uint8Array;
        built.set(url, bytes);
      }
      const found = bytes;
      sendRanged(
        req,
        res,
        found.byteLength,
        url.endsWith(".woff") ? "font/woff" : "image/png",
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
 * outside the repository (src/platform/deno/data_dir.ts: $ICARO_DATA, else ~/.quake) in
 * the dev and preview servers, so the page, src/fs/game_files.ts and sw.js keep
 * their URLs. DataDir_Candidates maps them (id1's paks and loose files to
 * <data>/id1/, game directories and ?base= folders to <data>/<name>/). Only
 * game file extensions (and .zip) are served, GET and HEAD only, with HTTP
 * Range as the engine's pak reads need. What the data folder lacks falls
 * through to Vite, which serves the repository's own static/ files (the SVG
 * icon, screenshots, vendor). A game directory's icaro-files.json is the
 * listing (src/platform/deno/serve_files.ts Serve_ListLooseFiles) of what both
 * folders hold for it, so the engine asks for no file or pak that isn't there;
 * Icaro's base, which the dev server builds in memory, has an empty one when
 * neither has such a directory.
 */
export function icaroGameDataPlugin(): Plugin {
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
      const path = Serve_SafePath(pathname);
      if (path === null) return next();
      const rest = path.slice("static/".length);
      const listingDir = Serve_ListingDir(path);
      if (listingDir !== null) {
        // by lower-case name: the data folder's copy is the one served
        const files = new Map<string, [string, number]>();
        let found = false;
        let allPaks = true;
        // A game directory is never id1's subfolder (static/maps/ is id1's
        // maps, not a game called maps): only id1's own listing comes from it
        const candidates = DataDir_Candidates(rest, data).filter((path) =>
          listingDir === "" || path === data + rest
        );
        // the repository's static/ files, which Vite serves after these
        candidates.push(fromRoot("./apps/web/static/") + rest);
        for (const candidate of candidates) {
          const body = await Serve_ListLooseFiles(
            candidate.slice(0, -SERVE_LOOSE_LISTING.length),
          );
          if (body === null) continue;
          found = true;
          const listing = JSON.parse(body) as {
            allPaks: boolean;
            files: [string, number][];
          };
          allPaks &&= listing.allPaks;
          for (const file of listing.files) {
            const key = file[0].toLowerCase();
            if (!files.has(key)) files.set(key, file);
          }
        }
        if (!found && listingDir !== dirname(BASE_PAK_PATH) + "/") {
          return next();
        }
        const body = JSON.stringify({ allPaks, files: [...files.values()] });
        res.setHeader("Content-Type", "application/json");
        res.setHeader("Cache-Control", "no-cache");
        res.end(req.method === "HEAD" ? undefined : body);
        return;
      }
      if (
        Serve_IsAllowedGameFile(rest) === false &&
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
    worklet: "src/platform/browser/audio/waterfx_worklet.ts",
    loader: "src/platform/browser/audio/web_audio_device.ts",
  },
  {
    worklet: "src/platform/browser/audio/stream_worklet.ts",
    loader: "src/platform/browser/audio/web_audio_stream.ts",
  },
];

/**
 * Bundles each of `AUDIO_WORKLETS` as a standalone content-hashed AudioWorklet
 * chunk with sourcemaps and rewrites the URL in its loader during production
 * builds, while keeping unbundled ESM working under the dev server and Deno
 * tests. The loader names the worklet as `new URL("<path from the loader>",
 * import.meta.url)`; a loader without it fails the build, so a moved file
 * can't drop its worklet from the bundle unnoticed.
 */
export function icaroAudioWorkletPlugin(): Plugin {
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
      let rel = posix.relative(posix.dirname(entry.loader), entry.worklet);
      if (!rel.startsWith(".")) rel = "./" + rel;
      const needle = `new URL("${rel}", import.meta.url)`;
      if (!code.includes(needle)) {
        this.error(
          `${entry.loader} does not load ${entry.worklet} as ${needle}`,
        );
      }
      return {
        code: code.replace(
          needle,
          `new URL(import.meta.ROLLUP_FILE_URL_${refIds.get(entry.loader)})`,
        ),
        map: null,
      };
    },
  };
}
